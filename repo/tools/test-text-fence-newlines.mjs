// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {fencedBlocks} from '../agent/text-surface.mjs';
import '../agent/markdown-server.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';

for (const [name, eol] of [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r']]) {
  test(`fences keep exact offsets, body and placement with ${name} lines`, () => {
    const prefix = 'Café 😀' + eol + eol;
    const body = '{"figures":[' + eol + '{"kind":"text","text":"Kept"}' + eol + ']}';
    const layout = '<!--md-layout:v1 {"width":50}-->';
    const block = '```rapier-draw id=kept alt="Kept"' + eol + body + eol + '```' + eol + layout + eol;
    const source = prefix + block + 'Later prose.';
    const rows = fencedBlocks(source);
    assert.equal(rows.length, 1);
    assert.deepEqual({id:rows[0].id,body:rows[0].body,layout:rows[0].layout,start:rows[0].start,end:rows[0].end,text:rows[0].text},
      {id:'kept',body,layout,start:prefix.length,end:prefix.length+block.length,text:block});
    assert.throws(() => fencedBlocks(source + eol + block), /unique/);
    assert.throws(() => fencedBlocks(prefix + '```rapier-draw id=kept' + eol + body), /Close/);
    assert.equal(fencedBlocks(prefix + '```text' + eol + block + '```').length, 0, 'a nested literal fence grants no drawing');
  });
}

for (const [name, eol] of [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r']]) {
  test(`a drawing edit preserves neighboring ${name} source and Undo`, async () => {
    const source = 'Before' + eol + eol + 'After' + eol;
    let id = 0;
    const kernel = createKernel({state:createState({documentId:'fence-source',filename:'fence.md',text:source}),
      clock:() => 1700000000000,mintId:prefix => prefix + ++id});
    const who = {actor:'agent',principal:'platform',transport:'platform'};
    const block = '```rapier-draw id=diagram alt="Kept"' + eol +
      '{"figures":[{"kind":"rect","id":"box","x":0,"y":0,"w":10,"h":10}]}' + eol + '```' + eol;
    const applied = await kernel.invoke('edit',{revision:0,changes:[{old:'After',new:block+'After'}]},who);
    assert.equal(applied.outcome,'applied');
    const text = kernel.snapshot().text;
    assert.ok(text.startsWith('Before' + eol + eol));
    assert.ok(text.includes(']' + eol + 'After' + eol), 'the fence closing line cannot consume the next paragraph boundary');
    assert.ok(text.includes('data:image/svg+xml'), 'the admitted fence becomes the editable drawing');
    assert.equal((await kernel.invoke('undo',{act:applied.act.id},who)).outcome,'applied');
    assert.equal(kernel.snapshot().text,source,'Undo restores every original source unit');
  });
}

test('mixed line endings keep each source unit and a neighboring fence boundary', () => {
  const first = '~~~rapier-comment id=one\r{"text":"One"}\r~~~\r';
  const second = '```rapier-comment id=two\r\n{"text":"Two"}\n```';
  const source = '\uFEFF# Heading\r\n\r' + first + 'Between\n' + second;
  const rows = fencedBlocks(source);
  assert.deepEqual(rows.map(row => [row.id,row.body]), [['one','{"text":"One"}'],['two','{"text":"Two"}']]);
  assert.deepEqual(rows.map(row => source.slice(row.start,row.end)), [first,second]);
});
