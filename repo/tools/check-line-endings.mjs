import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import {_rapierLineStartOffsets, _rapierSourceLineSpan, _splitByHeuristic} from '../editor/source-facts.mjs';
import {parseWill, stripOneTerminator, terminatorWidth, hasWillMarkers} from '../agent/will.mjs';
import {enforceWill} from '../agent/kernel.mjs';

const engineSource = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const ENDINGS = [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r']];

function loadEngine(names) {
  const source = declarations(engineSource, names);
  return vm.runInNewContext(source + '\n({' + names.join(',') + '})', {_rapierLineStartOffsets, _rapierSourceLineSpan});
}

let checks = 0, failures = 0;
function check(name, fn) {
  checks++;
  try { fn(); }
  catch (error) { failures++; console.error('FAIL ' + name + ': ' + (error && error.stack || error)); }
}

{
  const {_recoverFootnoteDefs} = loadEngine(['_recoverFootnoteDefs']);
  for (const [label, nl] of ENDINGS) {
    check('footnote-defs recovered on ' + label, () => {
      const markdown = ['Body text.', '', '[^one]: definition line one', '  continuation line', '', 'Tail.'].join(nl);
      const result = _recoverFootnoteDefs([], markdown);
      assert.equal(result.length, 1, 'exactly one recovered footnote block, got ' + result.length);
      const expectedRaw = '[^one]: definition line one' + nl + '  continuation line';
      assert.equal(result[0].type, 'footnote_reference');
      assert.equal(result[0].raw, expectedRaw, label + ' raw bytes');
      assert.equal(markdown.slice(result[0]._sourceStart, result[0]._sourceEnd), expectedRaw, label + ' span matches raw exactly');
    });
    check('footnote-defs already-covered block suppresses recovery on ' + label, () => {
      const markdown = ['[^one]: definition', '', 'Tail.'].join(nl);
      const covering = {_sourceStart: 0, _sourceEnd: markdown.length};
      const result = _recoverFootnoteDefs([covering], markdown);
      assert.equal(result.length, 1, 'no new block added when an existing block already spans it');
    });
  }
}

{
  const {_recoverAbbreviationDefs} = loadEngine(['_recoverAbbreviationDefs']);
  for (const [label, nl] of ENDINGS) {
    check('abbreviation-defs fence toggle on ' + label, () => {
      const markdown = ['```', '*[FAKE]: inside a fence, must not be recovered', '```', '',
        '*[HTML]: HyperText Markup Language', '', 'Body uses HTML here.'].join(nl);
      const result = _recoverAbbreviationDefs([], markdown);
      const recovered = result.filter(b => b.type === 'abbreviation_reference');
      assert.equal(recovered.length, 1, 'only the definition outside the fence is recovered, got ' + recovered.length);
      const expectedRaw = '*[HTML]: HyperText Markup Language';
      assert.equal(recovered[0].raw, expectedRaw, label + ' raw bytes');
      assert.equal(markdown.slice(recovered[0]._sourceStart, recovered[0]._sourceEnd), expectedRaw, label + ' span matches raw exactly');
    });
    check('abbreviation-defs dedup against an existing block\'s own raw on ' + label, () => {
      const markdown = ['*[HTML]: HyperText Markup Language', '', 'Body uses HTML here.'].join(nl);
      const existing = {raw: '*[HTML]: already defined here' + nl + 'more text', _sourceStart: 0, _sourceEnd: 10};
      const result = _recoverAbbreviationDefs([existing], markdown);
      const recovered = result.filter(b => b.type === 'abbreviation_reference');
      assert.equal(recovered.length, 0, 'the label already seen in an existing block\'s own raw is not re-added');
    });
  }
}

{
  const lines = ['line one', 'line two', '', 'line three', '```', 'fenced content', '```', '', 'line four'];
  const variants = Object.fromEntries(ENDINGS.map(([label, nl]) => [label, lines.join(nl)]));
  const normalize = raw => raw.replace(/\r\n|\r|\n/g, '␤');

  function proveAgainst(label, splitByHeuristic) {
    const results = Object.fromEntries(Object.entries(variants).map(([k, markdown]) => [k, splitByHeuristic(markdown)]));
    check(label + ': block count identical across endings', () => {
      assert.equal(results.CRLF.length, results.LF.length, 'CRLF vs LF: ' + JSON.stringify({LF: results.LF.length, CRLF: results.CRLF.length}));
      assert.equal(results.CR.length, results.LF.length, 'CR vs LF: ' + JSON.stringify({LF: results.LF.length, CR: results.CR.length}));
    });
    check(label + ': block text identical modulo ending bytes', () => {
      for (let i = 0; i < results.LF.length; i++) {
        assert.equal(normalize(results.CRLF[i].raw), normalize(results.LF[i].raw), 'block ' + i + ' (CRLF vs LF)');
        assert.equal(normalize(results.CR[i].raw), normalize(results.LF[i].raw), 'block ' + i + ' (CR vs LF)');
      }
    });
    check(label + ': CR spans are exact raw slices', () => {
      for (const block of results.CR) {
        assert.equal(variants.CR.slice(block._sourceStart, block._sourceEnd), block.raw);
      }
    });
  }

  proveAgainst('_splitByHeuristic', _splitByHeuristic);
}

{
  for (const [label, nl] of ENDINGS) {
    check('Will markers found on ' + label, () => {
      const text = ['Prose before.', '', '<!-- will/1 keep -->', 'Protected body line.', '<!-- /will -->', '', 'Prose after.'].join(nl);
      assert.equal(hasWillMarkers(text), true, label + ': hasWillMarkers');
      const will = parseWill(text);
      assert.equal(will.present, true, label + ': present');
      assert.equal(will.faults.length, 0, label + ': no faults: ' + JSON.stringify(will.faults));
      assert.equal(will.regions.length, 1, label + ': one region');
      assert.equal(will.regions[0].law, 'keep', label + ': region law');
      assert.equal(text.slice(will.regions[0].start, will.regions[0].end), 'Protected body line.' + nl, label + ': region content exact');
    });
  }

  check('terminatorWidth recognizes a bare CR (not only LF/CRLF)', () => {
    assert.equal(terminatorWidth(13, -1), 1, 'bare CR');
    assert.equal(terminatorWidth(10, 13), 2, 'CRLF');
    assert.equal(terminatorWidth(10, -1), 1, 'bare LF');
    assert.equal(terminatorWidth(65, -1), 0, 'no terminator');
  });
  check('stripOneTerminator strips exactly the document\'s own terminator, CR included', () => {
    assert.equal(stripOneTerminator('abc\r'), 'abc', 'CR');
    assert.equal(stripOneTerminator('abc\r\n'), 'abc', 'CRLF');
    assert.equal(stripOneTerminator('abc\n'), 'abc', 'LF');
    assert.equal(stripOneTerminator('abc'), 'abc', 'no terminator, unchanged');
    assert.equal(stripOneTerminator(''), '', 'empty, unchanged');
  });

  check('enforceWill: a CR-terminated append region rewrites correctly, byte for byte', () => {
    const CR = '\r';
    const beforeText = ['Head.', '<!-- will/1 append -->', 'Existing line.', '<!-- /will -->', 'Tail.'].join(CR);
    const insertAt = beforeText.indexOf('Existing line.') + 'Existing line.'.length;
    const afterText = beforeText.slice(0, insertAt) + ' MORE' + beforeText.slice(insertAt);
    const splices = [{pos: insertAt, removed: '', inserted: ' MORE'}];
    const verdict = enforceWill(beforeText, afterText, splices, {docKind: 'markdown', actor: 'agent'});
    assert.equal(verdict, null, 'a legitimate mid-line append inside a CR-terminated append region must not be refused: ' + JSON.stringify(verdict));
  });
  check('enforceWill: a genuine append-law violation on a CR-only document is still caught', () => {
    const CR = '\r';
    const beforeText = ['Head.', '<!-- will/1 append -->', 'Existing line.', '<!-- /will -->', 'Tail.'].join(CR);
    const regionStart = beforeText.indexOf('Existing line.');
    const afterText = beforeText.slice(0, regionStart) + 'REPLACED' + beforeText.slice(regionStart + 'Existing line.'.length);
    const splices = [{pos: regionStart, removed: 'Existing line.', inserted: 'REPLACED'}];
    const verdict = enforceWill(beforeText, afterText, splices, {docKind: 'markdown', actor: 'agent'});
    assert.equal(verdict && verdict.law, 'append', 'replacing the append region\'s own content must still be refused: ' + JSON.stringify(verdict));
  });
}

console.log((failures === 0 ? 'PASS' : 'FAIL') + ' check-line-endings: ' + (checks - failures) + '/' + checks + ' checks');
if (failures) process.exit(1);
