// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {readImportText, keepImportCharacters, finishImportCharacters} from '../notes/import-characters.mjs';

const fileBytes = readFileSync(new URL('fixtures/notes-import-utf8/utf8-oracles.json', import.meta.url));
assert.equal(createHash('sha256').update(fileBytes).digest('hex'), 'd2975cb093413320f09d500ee37342d0349778446b734381fb108f4400c58c72',
  'Fixture identity changed; review the independent oracle before updating.');
const cases = JSON.parse(fileBytes.toString('utf8'));

test('410 malformed/valid UTF-8 byte streams match independent CPython surrogateescape oracle', () => {
  assert.equal(cases.length, 410, 'Do not silently drop cases');
  for (const c of cases) {
    const warnings=[];
    const bytes=Uint8Array.from(Buffer.from(c.hex,'hex'));
    const actual=readImportText({bytes, name:'fixture.bin'}, warnings, 'fixture.bin');
    assert.equal(actual,c.expectedText,`content mismatch on fixture ${c.id} (${c.hex.slice(0,80)})`);
    const encoding=warnings.filter(w=>w.code==='import-encoding');
    assert.equal(encoding.length,c.invalid.length?1:0,`warning count on fixture ${c.id}`);
    if(c.invalid.length){
      assert.deepEqual(encoding[0].invalid,c.invalid,`invalid byte spans on fixture ${c.id}`);
      assert.equal(encoding[0].byteLength,bytes.byteLength,`byte length on fixture ${c.id}`);
    }
    assert.equal(warnings.length,encoding.length,`unexpected warnings on fixture ${c.id}`);
  }
});

test('unpaired UTF-16 units are escaped without loss of valid pairs or adjacent text', () => {
  const fixtures=[
    ['\ud800','\\uD800',[{offset:0,unit:'\\uD800'}]],
    ['\udc00','\\uDC00',[{offset:0,unit:'\\uDC00'}]],
    ['A\ud800B','A\\uD800B',[{offset:1,unit:'\\uD800'}]],
    ['A😀\udc00e\u0301','A😀\\uDC00e\u0301',[{offset:3,unit:'\\uDC00'}]],
    ['\ud800\udc00😀','\ud800\udc00😀',[]],
    ['\\uD800\ud800','\\uD800\\uD800',[{offset:6,unit:'\\uD800'}]],
    ['\ufeff\r\nA😀e\u0301\n','\ufeff\r\nA😀e\u0301\n',[]],
  ];
  for(const [source,expected,units] of fixtures){
    const warnings=[];
    assert.equal(keepImportCharacters(source,warnings,'fixture'),expected);
    assert.equal(warnings.length,units.length?1:0);
    if(units.length){
      assert.deepEqual(warnings[0].units,units);
      assert.equal(warnings[0].count,units.length);
    }
    const again=[];
    assert.equal(keepImportCharacters(expected,again,'fixture'),expected);
    assert.deepEqual(again,[]);
  }
});

test('repaired note bytes agree with repaired text and warning is retained', () => {
  const input={notes:[{name:'fixture.md',text:'A\ud800😀',bytes:Uint8Array.from([0x41,0xed,0xa0,0x80]),warnings:[]}],ok:true};
  const out=finishImportCharacters(input);
  assert.equal(out.notes[0].text,'A\\uD800😀');
  assert.deepEqual(Buffer.from(out.notes[0].bytes),Buffer.from(out.notes[0].text,'utf8'));
  assert.equal(out.notes[0].warnings?.[0]?.code,'import-unicode');
  assert.equal(input.notes[0].text,'A\ud800😀','input was not mutated');
});

test('malformed inputs are not silently accepted as source bytes', () => {
  assert.throws(()=>readImportText({bytes:'plain text'},[]),TypeError);
  assert.throws(()=>readImportText({},[]),TypeError);
  assert.equal(readImportText({text:'literal &#13; and \\uD800'},[]),'literal &#13; and \\uD800');
});
