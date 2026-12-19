// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importAttachments} from '../notes/import-attachments.mjs';

const plain = (text, sourceName='notes.md', rootId='A') => ({text,file:'notes.md',sourceName,rootId, warnings:[]});
const asset = (bytes=[0,128,255,2],name='doc.pdf',rootId='A') => ({sourceName:name,rootId,bytes:Uint8Array.from(bytes)});
const run = (s, sources=[asset()], config) => importAttachments([plain(s)],sources,config);
const same = (expected,actual,why) => assert.equal(actual,expected,why);

test('single attachment rewrites, literal/code shielding, and source bytes copied',()=>{
  const fixture = '😀e\u0301\r\nHEAD [doc](doc.pdf#page=2) TAIL\r';
  const src = asset();
  const result=run(fixture,[src]);
  same('😀e\u0301\r\nHEAD [doc](attachments/doc.pdf#page=2) TAIL\r',result.notes[0].text);
  assert.equal(result.notes[0].warnings.length,0);
  assert.deepEqual([...result.attachments[0].bytes],[0,128,255,2]);
  assert.notStrictEqual(result.attachments[0].bytes,src.bytes);
  src.bytes[0]=3;
  assert.equal(result.attachments[0].bytes[0],0);
  const masked='`[doc](doc.pdf)`\r\n```md\r\n[doc](doc.pdf)\r\n```\r\n';
  const kept=run(masked);
  same(masked,kept.notes[0].text);
  assert.equal(kept.attachments.length,0);
});

test('two links of varying lengths, UTF-16 prefixes, right-to-left edits, one stored asset',()=>{
  const s='🧪·[one](doc.pdf) | [two](./doc.pdf#x) | [three](doc.pdf)';
  const out=run(s);
  same('🧪·[one](attachments/doc.pdf) | [two](attachments/doc.pdf#x) | [three](attachments/doc.pdf)',out.notes[0].text);
  assert.equal(out.attachments.length,1);
  assert.equal(out.used.length,3);
  assert.deepEqual(out.notes[0].linkedAttachments,['doc.pdf']);
  assert.deepEqual([...out.notes[0].bytes], [...new TextEncoder().encode(out.notes[0].text)]);
});

test('missing and ambiguous resources must preserve full canonical source',()=>{
  const s='prefix [doc](doc.pdf) suffix\r\n';
  const absent=run(s,[]);
  same(s,absent.notes[0].text);
  assert.equal(absent.notes[0].warnings[0].code,'attachment_missing');
  assert.equal(absent.attachments.length,0);
  const ambiguous=run(s,[asset([1]),asset([2])]);
  same(s,ambiguous.notes[0].text);
  assert.equal(ambiguous.notes[0].warnings[0].code,'attachment_ambiguous');
  assert.equal(ambiguous.attachments.length,0);
});

test('an imported image link becomes an explicit attachment reference without altering other text',()=>{
  const s='👩‍🔬 ![alt](photo.png) # tail\r\n';
  const out=run(s,[asset([0,14,255],'photo.png')]);
  same('👩‍🔬 [alt](attachments/photo.png) # tail\r\n',out.notes[0].text);
  assert.equal(out.notes[0].warnings.filter(w=>w.code==='attachment_picture_preserved').length,1);
});

test('references and HTML src/href do not eat anchor suffixes',()=>{
  const a=run('[doc][a]\r\n\r\n[a]: doc.pdf#page=2');
  same('[doc][a]\r\n\r\n[a]: attachments/doc.pdf#page=2',a.notes[0].text);
  const b=run('<a href="doc.pdf#page=2">pdf</a>');
  same('<a href="attachments/doc.pdf#page=2">pdf</a>',b.notes[0].text);
});

test('unsafe paths, foreign root IDs, and code source notes refuse rewriting',()=>{
  for (const unsafe of ['../doc.pdf','https://example.com/doc.pdf','/doc.pdf']) {
    const s=`[doc](${unsafe})`;
    const out=run(s);
    same(s,out.notes[0].text);
    assert.equal(out.attachments.length,0);
  }
  const denied=run('[doc](doc.pdf)',[asset([1],'doc.pdf','B')]);
  same('[doc](doc.pdf)',denied.notes[0].text);
  const code=importAttachments([{...plain('[doc](doc.pdf)','code.js'),file:'code.js'}],[asset()]);
  same('[doc](doc.pdf)',code.notes[0].text);
  assert.equal(code.attachments.length,0);
});

function xor32(seed){let x=seed>>>0;return()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return x>>>0}}
const tokens=['😀','👩‍🔬','e\u0301','&amp;','\r\n','\r','\n','\t','\ufeff','\u2028','🍄'];
test('256 seeded Unicode/line-ending envelopes with exactly one live link',()=>{
  const rand=xor32(0xA11CE529);
  for(let i=0;i<256;i++){
    let pre='',post='';
    for(let j=0;j<1+(rand()%9);j++)pre+=tokens[rand()%tokens.length];
    for(let j=0;j<1+(rand()%9);j++)post+=tokens[rand()%tokens.length];
    const source=pre+'\nactive [file](doc.pdf)'+post;
    const result=run(source);
    const expected=pre+'\nactive [file](attachments/doc.pdf)'+post;
    same(expected,result.notes[0].text,`case ${i} source=${JSON.stringify(source)}`);
    assert.equal(result.attachments.length,1);
  }
});


test('unicode and percent-encoded attachment filenames preserve content and URI meaning',()=>{
  const source='🧵 [report](Zürich%20α.pdf#page=2)\r\n';
  const out=run(source,[asset([0,252,255],'Zürich α.pdf')]);
  same('🧵 [report](attachments/Z%C3%BCrich%20%CE%B1.pdf#page=2)\r\n',out.notes[0].text);
  assert.deepEqual([...out.attachments[0].bytes],[0,252,255]);
  assert.equal(out.attachments[0].name,'Zürich α.pdf');
});

test('unique source alias maps exactly one attachment; alias collisions refuse without guessing',()=>{
  const note=plain('lead [file](renamed.pdf) end','docs/note.md');
  const a={...asset([1],'folder/a.pdf'),sourceAliases:['renamed.pdf']};
  const b={...asset([2],'folder/b.pdf'),sourceAliases:['renamed.pdf']};
  const unique=importAttachments([note],[a]);
  same('lead [file](attachments/a.pdf) end',unique.notes[0].text);
  assert.deepEqual([...unique.attachments[0].bytes],[1]);
  const collision=importAttachments([note],[a,b]);
  same(note.text,collision.notes[0].text);
  assert.equal(collision.notes[0].warnings[0].code,'attachment_ambiguous');
  assert.equal(collision.attachments.length,0);
});

test('nested links and mixed reference definitions edit disjoint UTF-16 spans only',()=>{
  const a=asset([1],'doc.pdf'),b=asset([2],'photo.png');
  const note='prefix 🥑 [outer ![alt](photo.png)](doc.pdf) tail';
  const nested=run(note,[a,b]);
  same('prefix 🥑 [outer [alt](attachments/photo.png)](attachments/doc.pdf) tail',nested.notes[0].text);
  assert.deepEqual(new Set(nested.attachments.map(r=>r.name)),new Set(['doc.pdf','photo.png']));
  const refs='[A][doc]\r\n\r\n[doc]: doc.pdf\r\n[img]: photo.png\r\n![B][img]';
  const resolved=run(refs,[a,b]);
  same('[A][doc]\r\n\r\n[doc]: attachments/doc.pdf\r\n[img]: attachments/photo.png\r\n[B][img]',resolved.notes[0].text);
});

test('sources and notes are partitioned by root despite identical names',()=>{
  const sourceA=asset([1,2,3],'doc.pdf','A'),sourceB=asset([9,8,7],'doc.pdf','B');
  const noteA=plain('[doc](doc.pdf)','A.md','A');noteA.file='A.md';
  const noteB=plain('[doc](doc.pdf)','B.md','B');noteB.file='B.md';
  const out=importAttachments([noteA,noteB],[sourceA,sourceB]);
  assert.equal(out.attachments.length,2);
  assert.deepEqual(out.attachments.map(row=>[row.rootId,[...row.bytes]]),[['A',[1,2,3]],['B',[9,8,7]]]);
  same('[doc](attachments/doc.pdf)',out.notes[0].text);
  same('[doc](attachments/doc%202.pdf)',out.notes[1].text);
});

test('invalid/oversize asset is not copied and its link is preserved',()=>{
  const note=plain('[doc](doc.pdf)');
  const tooLarge={...asset(),oversize:true};
  const out=importAttachments([note],[tooLarge]);
  same(note.text,out.notes[0].text);
  assert.equal(out.attachments.length,0);
  assert.equal(out.notes[0].warnings[0].code,'attachment_missing');
});
