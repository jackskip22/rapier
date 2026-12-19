// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {crc32} from 'node:zlib';
import {TOOLS} from '../agent/catalog.mjs';
import {exportFilename} from '../agent/kernel.mjs';
import {exportRenderer} from '../mcp/export-port.mjs';
import {
  DEFAULT_TABLE_PATH,
  checkDoorNoView,
  parseMarkdownTable,
  renderMarkdownTable,
  runDoorNoView,
  verifyCatalogCoverage,
  verifyNoToolWordingChanges,
} from './door-no-view.mjs';

function minimalDocxBase64() {
  const entries = [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'],
    ['word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'],
  ];
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const dataBuf = Buffer.from(content, 'utf8');
    const sum = crc32(dataBuf);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + dataBuf.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]).toString('base64');
}

let sharedBaselineRun = null;

test('stand-in Door with no view and no paired editor matches docs/door-no-view.md and keeps the 8 tools untouched', async () => {
  sharedBaselineRun = await runDoorNoView();
  const verdict = await checkDoorNoView({precomputedRun: sharedBaselineRun});
  await verifyNoToolWordingChanges();
  assert.deepEqual(verdict.counts, {
    total: 176,
    works: 153,
    refuses: 23,
    byNature: 19,
    limitToLift: 4,
  });
});

test('fails when a refusing row becomes working on the Door (the Door\'s own PDF lifted pdf, 17 Dec)', async () => {
  const run = sharedBaselineRun ?? await runDoorNoView();
  const {rows} = parseMarkdownTable(await readFile(DEFAULT_TABLE_PATH, 'utf8'));
  const stale = structuredClone(rows), pdfIdx = stale.findIndex(r => r.call === 'export {to:"file", format:"pdf"}');
  assert.ok(pdfIdx >= 0);
  stale[pdfIdx] = {...stale[pdfIdx], result: 'refuses', outcome: 'refused', reason: 'editor_unavailable', standing: 'limit to lift'};
  await assert.rejects(
    () => checkDoorNoView({tableMarkdown: renderMarkdownTable(stale), precomputedRun: run}),
    err => {
      assert.match(err.message, /No-view Door results differed from docs\/door-no-view\.md/);
      assert.match(err.message, /export \{to:"file", format:"pdf"\}.*Door returned \[export \| export \{to:"file", format:"pdf"\} \| works \| ok \| -\]/);
      return true;
    },
  );
});

test('fails when a working row flips to refuses, a refuses row flips to works, or a refusal reason changes', async () => {
  const run = sharedBaselineRun ?? await runDoorNoView();
  const disk = await readFile(DEFAULT_TABLE_PATH, 'utf8');
  const {rows} = parseMarkdownTable(disk);

  const flippedToRefuses = structuredClone(rows);
  const openIdx = flippedToRefuses.findIndex(r => r.call === 'open {text, filename}');
  assert.ok(openIdx >= 0);
  flippedToRefuses[openIdx] = {
    ...flippedToRefuses[openIdx],
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'limit to lift',
  };
  await assert.rejects(
    () => checkDoorNoView({tableMarkdown: renderMarkdownTable(flippedToRefuses), precomputedRun: run}),
    /open \{text, filename\}.*table has \[open \| open \{text, filename\} \| refuses/,
  );

  const flippedToWorks = structuredClone(rows);
  const imageIdx = flippedToWorks.findIndex(r => r.call === 'read {document, as:"image"}');
  assert.ok(imageIdx >= 0);
  flippedToWorks[imageIdx] = {
    ...flippedToWorks[imageIdx],
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
  };
  await assert.rejects(
    () => checkDoorNoView({tableMarkdown: renderMarkdownTable(flippedToWorks), precomputedRun: run}),
    /read \{document, as:"image"\}.*Door returned \[read \| read \{document, as:"image"\} \| refuses/,
  );

  const changedReason = structuredClone(rows);
  changedReason[imageIdx] = {
    ...changedReason[imageIdx],
    reason: 'export_unavailable',
  };
  await assert.rejects(
    () => checkDoorNoView({tableMarkdown: renderMarkdownTable(changedReason), precomputedRun: run}),
    /read \{document, as:"image"\}.*export_unavailable.*editor_unavailable/,
  );
});

test('fails when a new tool or new schema enum value has no row in the table', async () => {
  const run = sharedBaselineRun ?? await runDoorNoView();

  const nineTools = [
    ...run.listedTools,
    {name: 'publish', description: 'Extra tool', inputSchema: {type: 'object', properties: {}}},
  ];
  assert.throws(
    () => verifyCatalogCoverage({listedTools: nineTools, catalogTools: TOOLS, executedCalls: run.executed}),
    /Expected 8 tools in tools\/list, got 9/,
  );

  const renamedTools = run.listedTools.map(t => (t.name === 'feedback' ? {...t, name: 'report'} : t));
  assert.throws(
    () => verifyCatalogCoverage({listedTools: renamedTools, catalogTools: TOOLS, executedCalls: run.executed}),
    /The 8 listed tool names must stay unchanged/,
  );

  const extraShowTarget = structuredClone(run.listedTools);
  const showTool = extraShowTarget.find(t => t.name === 'show');
  showTool.inputSchema.properties.target.enum.push('split_screen');
  assert.throws(
    () => verifyCatalogCoverage({listedTools: extraShowTarget, catalogTools: TOOLS, executedCalls: run.executed}),
    /Missing no-view table row for enum value show\.target="split_screen"/,
  );

  const extraColour = structuredClone(run.listedTools);
  const editTool = extraColour.find(t => t.name === 'edit');
  editTool.inputSchema.properties.fields.properties.colour.enum.push('indigo');
  assert.throws(
    () => verifyCatalogCoverage({listedTools: extraColour, catalogTools: TOOLS, executedCalls: run.executed}),
    /Missing no-view table row for enum value edit\.fields\.colour="indigo"/,
  );

  const missingOneExportCell = run.executed.filter(
    c => !(c.tool === 'export' && c.args.to === 'clipboard' && c.args.format === 'svg'),
  );
  assert.throws(
    () => verifyCatalogCoverage({listedTools: run.listedTools, catalogTools: TOOLS, executedCalls: missingOneExportCell}),
    /Missing no-view export row for to="clipboard" format="svg"/,
  );
});
