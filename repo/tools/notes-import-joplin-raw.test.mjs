import test from 'node:test';
import assert from 'node:assert/strict';
import {openContainers, importAny, sourceOf} from '../notes/import.mjs';
import {importJoplin} from '../notes/import-joplin.mjs';
import {importNotion} from '../notes/import-notion.mjs';
import {importMarkdown} from '../notes/import-markdown.mjs';

const enc = new TextEncoder();
const importers = {joplin: importJoplin, notion: importNotion, markdown: importMarkdown};

test('Joplin RAW linked audio resource lands once under audio/ without duplicating into attachments/', async () => {
  const noteId = '10000000000000000000000000000002';
  const wavId  = '10000000000000000000000000000006';
  const wavBytes = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 65, 86, 69]);
  const noteMd = `Glacier Camp\n\nListen [Voice](:/${wavId})\n\nid: ${noteId}\nparent_id:\ncreated_time: 2026-10-06T09:00:00.000Z\nupdated_time: 2026-10-06T10:00:00.000Z\nauthor:\nis_todo: 0\nmarkup_language: 1\ntype_: 1\nuser_data:\n`;
  const resMd = `wind.wav\n\nid: ${wavId}\nmime: audio/wav\nfilename:\nfile_extension: wav\nsize: ${wavBytes.length}\ntype_: 4\n`;

  assert.equal(sourceOf({name: `${noteId}.md`, text: noteMd}), 'joplin', 'sourceOf classifies Joplin RAW note with empty trailing field as joplin');

  const entries = await openContainers([
    {name: `${noteId}.md`, bytes: enc.encode(noteMd)},
    {name: `${wavId}.md`, bytes: enc.encode(resMd)},
    {name: `resources/${wavId}.wav`, bytes: wavBytes},
  ]);
  const res = await importAny(entries, {existing: [], index: {notes: {}, sections: []}}, importers);
  assert.equal(res.notes.length, 1);
  assert.equal(res.audio.length, 1);
  assert.equal(res.audio[0].name, 'Glacier Camp.1.wav');
  assert.equal(res.attachments.length, 0, 'linked sound resource must not also be copied into attachments/');
  assert.deepEqual(res.notes[0].ownedRecordings, ['audio/Glacier%20Camp.1.wav']);
  const wavAcc = res.accounting.find(r => r.name === `resources/${wavId}.wav`);
  assert.deepEqual(wavAcc?.files, ['Glacier Camp.md']);
});
