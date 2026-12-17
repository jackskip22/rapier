// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {penPath, signingPenPath, DRAW_PENS, SIGNING_PEN_OPTIONS, FINE_PEN_OPTIONS} from './pen-path.mjs';
import {
	RAPIER_DRAW_PENS,
	RAPIER_DRAW_VERSION,
	_rapierDrawAdmitRecipe,
	_rapierDrawBuildSVG,
	_rapierDrawReadRecipeFromSVGText,
	_rapierDrawMergeAgentRecipe,
	_rapierDrawApplyShapesPatch,
} from './core.mjs';
import {editDrawing} from './edit.mjs';
import {retainedSVG, renderSVGCase, assertSVGPreserved, checkSVGPreservation} from '../tools/corpus/svg-preservation.mjs';
import {stubRuntime, call} from '../tools/witnesses/_hosted-lib.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {blockIds} from '../tools/witnesses/_drawing-text-fixture.mjs';
import {readOpenRasterMembers} from '../images/openraster.mjs';

const SAMPLE_STROKE = [
	[24, 60, 0],
	[42, 46, 16],
	[68, 41, 32],
	[96, 52, 48],
	[126, 63, 64],
	[154, 49, 80],
	[182, 44, 96],
];

test('Named pens match Ink, Writing (signing recipe, opening size 3), and Fine (thinning 0.15, size 2)', () => {
	assert.deepEqual(Object.keys(DRAW_PENS), ['ink', 'writing', 'fine']);
	assert.equal(RAPIER_DRAW_PENS, DRAW_PENS);
	assert.deepEqual(DRAW_PENS.ink, {
		size: 9,
		taper: 2,
		options: {thinning: 0.6, smoothing: 0.5, streamline: 0.5, last: true},
	});
	assert.deepEqual(DRAW_PENS.writing, {
		size: 3,
		taper: 0,
		options: SIGNING_PEN_OPTIONS,
	});
	assert.deepEqual(DRAW_PENS.fine, {
		size: 2,
		taper: 0,
		options: FINE_PEN_OPTIONS,
	});

	assert.equal(penPath(SAMPLE_STROKE, {size: 9, pen: 'ink'}), penPath(SAMPLE_STROKE, {size: 9}));
	assert.equal(penPath(SAMPLE_STROKE, {pen: 'ink'}), penPath(SAMPLE_STROKE));

	assert.equal(penPath(SAMPLE_STROKE, {pen: 'writing'}), signingPenPath(SAMPLE_STROKE, {size: 3}));
	assert.equal(penPath(SAMPLE_STROKE, {size: 6, pen: 'writing'}), signingPenPath(SAMPLE_STROKE, {size: 6}));

	const inkD = penPath(SAMPLE_STROKE, {pen: 'ink'});
	const writingD = penPath(SAMPLE_STROKE, {pen: 'writing'});
	const fineD = penPath(SAMPLE_STROKE, {pen: 'fine'});
	assert.ok(inkD.startsWith('M') && writingD.startsWith('M') && fineD.startsWith('M'));
	assert.notEqual(inkD, writingD);
	assert.notEqual(writingD, fineD);
	assert.notEqual(penPath(SAMPLE_STROKE, {size: 4, pen: 'writing'}), penPath(SAMPLE_STROKE, {size: 4, pen: 'fine'}));
});

test('Every existing drawing without shape.pen renders 100% byte-identical', async () => {
	const legacy = {
		version: RAPIER_DRAW_VERSION,
		canvas: {w: 320, h: 180},
		strokes: [{pts: SAMPLE_STROKE}],
		shapes: [
			{id: 's1', stroke: 0, recognized: 'ink', asDrawn: true, brush: 'brush', nib: 9, smooth: 25, seed: 42},
			{id: 's2', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'outline', geom: {cx: 120, cy: 90, w: 80, h: 44}, seed: 7},
		],
	};
	const svgLegacy = _rapierDrawBuildSVG(legacy);
	assert.ok(!svgLegacy.includes('data-pen='), 'legacy strokes carry no data-pen attribute');
	assert.ok(!svgLegacy.includes('"pen":'), 'legacy metadata adds no pen field');
	const reopened = _rapierDrawReadRecipeFromSVGText(svgLegacy);
	assert.equal(reopened.shapes[0].pen, undefined);
	assert.equal(_rapierDrawBuildSVG(reopened), svgLegacy, 're-saving legacy drawing is byte-identical');

	for (const entry of retainedSVG()) {
		if (entry.svg !== undefined) assert.equal(renderSVGCase(entry), entry.svg, entry.name + ' renders byte-identical');
		assertSVGPreserved(entry);
	}
	const preservation = await checkSVGPreservation({casesPerSeed: 12});
	assert.deepEqual(preservation.failures, []);
});

test('Pen name round-trips through save, reopen, the Door, and OpenRaster/SVG/Markdown export', async () => {
	const mixed = {
		version: RAPIER_DRAW_VERSION,
		canvas: {w: 360, h: 220},
		strokes: [
			{pts: SAMPLE_STROKE},
			{pts: SAMPLE_STROKE.map(([x, y, t]) => [x, y + 40, t])},
			{pts: SAMPLE_STROKE.map(([x, y, t]) => [x, y + 80, t])},
		],
		shapes: [
			{id: 's1', stroke: 0, recognized: 'ink', asDrawn: true, brush: 'brush', pen: 'ink', nib: 12, smooth: 25, seed: 11},
			{id: 's2', stroke: 1, recognized: 'ink', asDrawn: true, brush: 'brush', pen: 'writing', nib: 3, smooth: 25, seed: 22},
			{id: 's3', stroke: 2, recognized: 'ink', asDrawn: true, brush: 'brush', pen: 'fine', nib: 2, smooth: 25, seed: 33},
		],
	};
	const savedSvg = _rapierDrawBuildSVG(mixed);
	assert.match(savedSvg, /data-shape-id="s1" data-brush="brush" data-pen="ink"/);
	assert.match(savedSvg, /data-shape-id="s2" data-brush="brush" data-pen="writing"/);
	assert.match(savedSvg, /data-shape-id="s3" data-brush="brush" data-pen="fine"/);

	const reopened = _rapierDrawReadRecipeFromSVGText(savedSvg);
	assert.deepEqual(reopened.shapes.map(s => [s.id, s.pen, s.nib]), [
		['s1', 'ink', 12],
		['s2', 'writing', 3],
		['s3', 'fine', 2],
	]);
	assert.equal(_rapierDrawBuildSVG(reopened), savedSvg, 'reopened mixed-pen drawing renders byte-identical as drawn');

	assert.equal(_rapierDrawAdmitRecipe({...mixed, shapes: [{...mixed.shapes[0], pen: 'crayon'}]}), null);

	const moved = editDrawing(reopened, ['s2'], {type: 'move', dx: 10, dy: 5}).recipe;
	assert.equal(moved.shapes.find(s => s.id === 's2').pen, 'writing');
	const duped = editDrawing(reopened, ['s3'], {type: 'duplicate', dx: 8, dy: 8}).recipe;
	assert.equal(duped.shapes.at(-1).pen, 'fine');
	const relooked = editDrawing(reopened, ['s2'], {type: 'set_look', pen: 'fine'}).recipe;
	assert.equal(relooked.shapes.find(s => s.id === 's2').pen, 'fine');

	const b64 = Buffer.from(savedSvg, 'utf8').toString('base64');
	const md = '# Notes\n\n<!-- rapier-block:hand-block -->\n![Handwriting][hand-1]\n\n[hand-1]: data:image/svg+xml;base64,' + b64 + '\n';
	const env = stubRuntime();
	const opened = await call(env, 'open', {text: md, filename: 'notes.md'});
	const doc = opened.document;
	const ids = blockIds(opened.text);
	assert.equal(ids.length, 1);
	const blockId = ids[0];

	const readBlock = await call(env, 'read', {document: doc, block: blockId});
	assert.equal(readBlock.outcome, 'ok');
	assert.match(readBlock.text, /"pen": "ink"/);
	assert.match(readBlock.text, /"pen": "writing"/);
	assert.match(readBlock.text, /"pen": "fine"/);

	const editedFence = readBlock.text.replace('"id": "s2",', '"id": "s2",\n      "ink": "blue",');
	const editRes = await call(env, 'edit', {
		document: doc,
		revision: readBlock.revision,
		changes: [{block: blockId, old: readBlock.text, new: editedFence}],
	});
	assert.equal(editRes.outcome, 'applied', JSON.stringify(editRes));

	const owner = [...env.__instances.values()][0];
	const afterMd = owner.readState(owner.ctx.storage.kv.get('head')).text;
	const urlMatch = /\[[^\]]+\]:\s*(data:image\/svg\+xml[^\s]+)/.exec(afterMd);
	assert.ok(urlMatch, 'updated drawing asset present in document');
	const rawSvgAfterDoor = urlMatch[1].includes(';base64,')
		? Buffer.from(urlMatch[1].split(';base64,')[1], 'base64').toString('utf8')
		: decodeURIComponent(urlMatch[1].slice(urlMatch[1].indexOf(',') + 1));
	const afterDoorRecipe = _rapierDrawReadRecipeFromSVGText(rawSvgAfterDoor);
	assert.deepEqual(afterDoorRecipe.shapes.map(s => [s.id, s.pen, s.ink || null]), [
		['s1', 'ink', null],
		['s2', 'writing', 'blue'],
		['s3', 'fine', null],
	]);

	const merged = _rapierDrawMergeAgentRecipe(reopened, reopened, afterDoorRecipe);
	assert.deepEqual(merged.shapes.map(s => s.pen), ['ink', 'writing', 'fine']);
	const patched = _rapierDrawApplyShapesPatch(reopened, {remove: ['s1']});
	assert.deepEqual(patched.shapes.map(s => s.pen), ['writing', 'fine']);

	const expMd = await call(env, 'export', {document: doc, format: 'markdown'});
	assert.equal(expMd.outcome, 'ok');
	assert.ok(expMd.downloadUrl, 'Door markdown export produced downloadUrl');
	const dlMd = await handleMcp(new Request(expMd.downloadUrl), env);
	assert.equal(dlMd.status, 200);
	const exportedMdText = await dlMd.text();
	const expUrlMatch = /\[[^\]]+\]:\s*(data:image\/svg\+xml[^\s]+)/.exec(exportedMdText);
	assert.ok(expUrlMatch);
	const expSvgFromMd = expUrlMatch[1].includes(';base64,')
		? Buffer.from(expUrlMatch[1].split(';base64,')[1], 'base64').toString('utf8')
		: decodeURIComponent(expUrlMatch[1].slice(expUrlMatch[1].indexOf(',') + 1));
	assert.deepEqual(_rapierDrawReadRecipeFromSVGText(expSvgFromMd).shapes.map(s => s.pen), ['ink', 'writing', 'fine']);

	const expSvg = await call(env, 'export', {document: doc, format: 'svg'});
	assert.equal(expSvg.outcome, 'ok');
	const expSvgText = typeof expSvg.svg === 'string'
		? expSvg.svg
		: await (await handleMcp(new Request(expSvg.downloadUrl), env)).text();
	assert.ok(expSvgText.includes('<path'), 'Door SVG export contains vector stroke paths');

	const png1x1 = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64'));
	const encoder = new TextEncoder();
	const oraMembers = new Map([
		['mimetype', encoder.encode('image/openraster')],
		['stack.xml', encoder.encode('<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="360" h="220"><stack/></image>\n')],
		['mergedimage.png', png1x1],
		['Thumbnails/thumbnail.png', png1x1],
		['drawing.svg', encoder.encode(rawSvgAfterDoor)],
	]);
	const importedOra = await readOpenRasterMembers({
		has: name => oraMembers.has(name),
		read: async name => oraMembers.get(name),
		verify: async () => {},
	}, {check() {}});
	assert.equal(importedOra.editable, true);
	const oraRecipe = _rapierDrawReadRecipeFromSVGText(new TextDecoder().decode(importedOra.bytes));
	assert.deepEqual(oraRecipe.shapes.map(s => [s.id, s.pen]), [
		['s1', 'ink'],
		['s2', 'writing'],
		['s3', 'fine'],
	]);
});
